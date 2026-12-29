"""Check release copies without printing file contents, settings or credentials."""
import sys
from pathlib import Path

root = Path(sys.argv[1])
if not (root / 'Contents/Resources/runtime/studio-api').is_file():
    sys.exit('缺少本地服务')
secrets = []
config = Path(__file__).resolve().parents[1] / 'backend/.env'
if config.is_file():
    for line in config.read_text().splitlines():
        key, _, value = line.partition('=')
        value = value.strip().strip('"').strip("'")
        if any(term in key.upper() for term in ('KEY', 'TOKEN', 'SECRET', 'PASSWORD')) and len(value) >= 10:
            secrets.append(value.encode())
count = 0
for path in root.rglob('*'):
    if path.name.startswith('.env') or path.suffix in ('.db', '.sqlite', '.sqlite3', '.pem.key') or path.name in ('uploads','workspace','online','desktop-preview'):
        sys.exit('安装包中有不应分发的文件')
    if path.is_symlink() and not path.resolve().is_relative_to(root.resolve()):
        sys.exit('安装包存在外部文件引用')
    if path.is_file():
        count += 1
        data = path.read_bytes()
        if any(secret in data for secret in secrets):
            sys.exit('凭据扫描未通过')
print('包内配置、项目数据及本机凭据排除检查通过，共检查', count, '个文件')
