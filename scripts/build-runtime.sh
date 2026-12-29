#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
cache="$HOME/Library/Caches/AI-Studio-dev"
envdir="$cache/packenv"
if [ ! -x "$envdir/bin/pyinstaller" ]; then
  backend/.venv/bin/python -m venv "$envdir"
  "$envdir/bin/python" -m pip install -r backend/requirements.txt pyinstaller==6.22.3
fi
bash scripts/build-vision.sh "$cache/mira-vision"
"$envdir/bin/pyinstaller" --add-binary "$cache/mira-vision:." -y --name studio-api --onedir --noupx \
  --distpath "$cache/runtime" --workpath "$cache/freeze" --specpath "$cache" \
  --paths "$PWD/backend" --add-data "$PWD/backend/app/knowledge:app/knowledge" \
  --add-data "$PWD/backend/alembic.ini:." --add-data "$PWD/backend/alembic/env.py:alembic" \
  --add-data "$PWD/backend/alembic/versions/*.py:alembic/versions" \
  --hidden-import sqlalchemy.dialects.sqlite --hidden-import app.services.cloud_api_adapter \
  --collect-submodules uvicorn --hidden-import python_multipart --hidden-import multipart \
  --exclude-module pytest --exclude-module tkinter "$PWD/scripts/studio_backend.py"
