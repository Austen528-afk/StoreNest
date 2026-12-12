"""Read an aggregate from a disposable emulator without restarting the application."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

package = "za.storenest.bankbridge.lab"
if subprocess.check_output(["adb", "-e", "shell", "getprop", "ro.kernel.qemu"]).strip() != b"1":
    raise SystemExit("Disposable emulator required")

# Read only from the app sandbox. SQLite replays committed WAL frames on the
# private copy. A checkpoint across reads can yield a transient invalid copy.
with tempfile.TemporaryDirectory() as directory:
    for name in ("synthetic.db", "synthetic.db-wal"):
        result = subprocess.run(["adb", "-e", "exec-out", "run-as", package,
                                 "cat", "databases/" + name], capture_output=True, timeout=8)
        if result.returncode == 0:
            (Path(directory) / name).write_bytes(result.stdout)
    os.chdir(directory)
    try:
        with sqlite3.connect("file:synthetic.db?mode=ro", uri=True) as db:
            counts = dict(db.execute("SELECT state, count(*) FROM upload_queue GROUP BY state"))
            if "--health" in sys.argv:
                row = db.execute("SELECT state FROM upload_enrollment WHERE slot=1").fetchone()
                counts["enrollment"] = row[0] if row else None
                print(json.dumps(counts))
            else:
                print(counts.get("quarantined", 0))
    except sqlite3.DatabaseError:
        print("{}" if "--health" in sys.argv else -1)
