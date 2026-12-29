"""Keep the development API lifecycle bound to the browser bridge or Mac window."""

import os
import signal
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import argparse
import uvicorn
from app.main import create_app
from app.core.config import Settings
from layout_bridge import install_layout_route


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--host", choices=["127.0.0.1"], required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    settings = Settings.from_env(host=args.host, port=args.port, data_dir=args.data_dir)
    app = install_layout_route(create_app(settings))
    uvicorn.run(app, host=args.host, port=args.port, access_log=False, log_level="warning",
                loop="asyncio", http="h11", ws="none")



def watch_parent(parent: int) -> None:
    while os.getppid() == parent and parent > 1:
        time.sleep(1)
    os.kill(os.getpid(), signal.SIGTERM)


if __name__ == "__main__":
    if os.getenv("STUDIO_DETACHED_CHECK") != "1":
        threading.Thread(target=watch_parent, args=(os.getppid(),), daemon=True).start()
    main()
