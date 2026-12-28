"""Compile sources without importing the service or creating bytecode files."""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
for path in sorted((root / "services/market-python/app").rglob("*.py")):
    compile(path.read_bytes(), str(path), "exec")
    print("Syntax OK:", path.relative_to(root))
