from __future__ import annotations

import fcntl
import json
import os
import tempfile
from contextlib import contextmanager
from pathlib import Path
from threading import RLock
from typing import Any, Iterator


class KeeperState:
    def __init__(self, path: Path):
        self.path = path
        self._mutex = RLock()
        self._locked = False
        self.data: dict[str, Any] = {"schemaVersion": 1, "pending": {}}
        self.load()

    @property
    def pending(self) -> dict[str, dict[str, Any]]:
        value = self.data.setdefault("pending", {})
        if not isinstance(value, dict):
            raise ValueError("keeper state pending field is corrupt")
        return value

    def load(self) -> None:
        if not self.path.exists():
            self.data = {"schemaVersion": 1, "pending": {}}
            return
        with self.path.open(encoding="utf-8") as handle:
            loaded = json.load(handle)
        if not isinstance(loaded, dict) or loaded.get("schemaVersion") != 1:
            raise ValueError("unsupported keeper state file")
        self.data = loaded

    @contextmanager
    def transaction(self) -> Iterator[None]:
        # Lock a stable sibling inode: save atomically replaces the state file itself.
        with self._mutex:
            if self._locked:
                yield
                return
            self.path.parent.mkdir(parents=True, exist_ok=True)
            lock_path = self.path.with_name(self.path.name + ".lock")
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                self.load()
                self._locked = True
                try:
                    yield
                finally:
                    self._locked = False
            finally:
                os.close(fd)

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(prefix=f".{self.path.name}.", dir=self.path.parent)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(self.data, handle, indent=2, sort_keys=True)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(temporary, 0o600)
            os.replace(temporary, self.path)
            directory = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def set_pending(self, target: str, record: dict[str, Any]) -> None:
        with self.transaction():
            self.pending[target.lower()] = record
            self._save()

    def clear_pending(self, target: str) -> None:
        with self.transaction():
            self.pending.pop(target.lower(), None)
            self._save()
