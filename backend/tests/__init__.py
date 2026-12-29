"""pytest 测试包。"""

# 测试会话随进程生成，不读取本地账户、外部服务或环境变量。
from secrets import token_hex

SESSION_VALUE = token_hex(24)
ADAPTER_VALUE = token_hex(24)
OTHER_SESSION = token_hex(24)
INVALID_VALUE = token_hex(24)
REDACTION_VALUE = token_hex(24)
HIDDEN_VALUE = token_hex(24)
