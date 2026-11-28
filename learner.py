#!/usr/bin/env python3
"""Tiny JSON-backed lesson store. Lesson text is always data, never executable code."""
import json
import os
import sys
import tempfile
from pathlib import Path

DEFAULT_FILE = Path(__file__).with_name("kiko_knowledge.json")


def store_path():
    return Path(os.environ.get("KIKO_LEARN_FILE", str(DEFAULT_FILE))).expanduser()


def load_data():
    path = store_path()
    if not path.exists():
        return {"version": 1, "lessons": []}
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data, dict) or not isinstance(data.get("lessons"), list):
            raise ValueError("Knowledge file has an unexpected format.")
        clean = [x for x in data["lessons"] if isinstance(x, str) and x.strip()]
        return {"version": 1, "lessons": clean}
    except (json.JSONDecodeError, OSError, ValueError) as exc:
        raise RuntimeError(f"Knowledge file could not be read safely: {exc}") from exc


def save_data(data):
    path = store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def emit(value):
    print(json.dumps(value, ensure_ascii=False))


def main():
    if len(sys.argv) < 2:
        emit({"ok": False, "error": "Missing action."})
        return 2
    action = sys.argv[1]
    try:
        data = load_data()
        if action == "list":
            emit({"ok": True, "lessons": data["lessons"]})
            return 0
        if action == "add":
            if len(sys.argv) < 3:
                emit({"ok": False, "error": "Missing lesson."})
                return 0
            lesson = sys.argv[2].strip()
            max_lessons = int(sys.argv[3]) if len(sys.argv) > 3 else 500
            max_length = int(sys.argv[4]) if len(sys.argv) > 4 else 1000
            if not lesson:
                emit({"ok": False, "error": "Lesson cannot be empty."})
                return 0
            if len(lesson) > max_length:
                emit({"ok": False, "error": f"Lesson exceeds {max_length} characters."})
                return 0
            lessons = data["lessons"]
            if any(existing.casefold() == lesson.casefold() for existing in lessons):
                emit({"ok": True, "duplicate": True, "error": "That lesson is already saved."})
                return 0
            if len(lessons) >= max_lessons:
                emit({"ok": False, "error": f"Knowledge store is full ({max_lessons} lessons)."})
                return 0
            lessons.append(lesson)
            save_data(data)
            emit({"ok": True, "count": len(lessons)})
            return 0
        emit({"ok": False, "error": "Unknown storage action."})
        return 2
    except Exception as exc:
        emit({"ok": False, "error": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
