"""Re-renders every ApplyForge diagram: python3 docs/diagrams/src/build_all.py  (needs: pip install cairosvg)."""

import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent
for script in ["e2e.py", "hld_components.py", "seq_apply.py", "seq_failures.py", "deployment.py", "state_machine.py"]:
    subprocess.run([sys.executable, str(HERE / script), str(OUT)], check=True, cwd=HERE)
