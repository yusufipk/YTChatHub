"""Regression tests for the stream player's read-only IPC queries."""

import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('now_playing', Path(__file__).with_name('now-playing.py'))
watcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watcher)


class NowPlayingTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve() / 'music'
        self.folder.mkdir()
        self.track = self.folder / 'Song.mp3'
        self.track.touch()

    def tracks(self, *responses):
        replies = b''.join(json.dumps(v if isinstance(v, dict) else {
            'request_id': i, 'error': 'success', 'data': v
        }).encode() + b'\n' for i, v in enumerate(responses, 1))
        with patch('socket.socket') as socket, patch.object(watcher, 'obs_pids', return_value=[]):
            client = socket.return_value.__enter__.return_value
            client.makefile.return_value = io.BytesIO(replies)
            result = watcher.open_tracks(str(self.folder))
            for i, call in enumerate(client.sendall.call_args_list, 1):
                request = json.loads(call.args[0])
                self.assertEqual(request['command'][0], 'get_property')
                self.assertEqual(request['request_id'], i)
            return result

    def test_playing(self):
        self.assertEqual(self.tracks(False, str(self.track)), [str(self.track)])

    def test_interleaved_events_and_unrelated_replies(self):
        result = self.tracks(
            {'event': 'start-file'},
            {'request_id': 1, 'error': 'success', 'data': False},
            {'request_id': 1, 'error': 'success', 'data': True},
            {'event': 'file-loaded'},
            {'request_id': 2, 'error': 'success', 'data': str(self.track)},
        )
        self.assertEqual(result, [str(self.track)])

    def test_paused_or_disconnected(self):
        self.assertEqual(self.tracks(True, str(self.track)), [])
        self.assertEqual(self.tracks(False, None), [])
        self.assertEqual(self.tracks(), [])

    def test_outside_library(self):
        outside = self.folder.parent / 'music-private.mp3'
        outside.touch()
        link = self.folder / 'link.mp3'
        link.symlink_to(outside)
        for path in (outside, link, 'https://example.org/song.mp3', 'song.mp3'):
            self.assertEqual(self.tracks(False, str(path)), [])

    def test_obs_fallback(self):
        with patch('socket.socket', side_effect=FileNotFoundError), \
                patch.object(watcher, 'obs_pids', return_value=['123']), \
                patch.object(os, 'listdir', return_value=['4']), \
                patch.object(os, 'readlink', return_value=str(self.track)):
            self.assertEqual(watcher.open_tracks(str(self.folder)), [str(self.track)])


if __name__ == '__main__':
    unittest.main()
