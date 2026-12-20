import argparse
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("file", type=Path)
parser.add_argument("--rows", type=int, default=1000000)
parser.add_argument("--gib", action="store_true")
args = parser.parse_args()
row = b"00001,00002,003\n"
rows = 2**30 // len(row) if args.gib else args.rows
with args.file.open("xb") as output:
    for offset in range(0, rows, 65536):
        output.write(row * min(rows - offset, 65536))
print(rows, args.file.stat().st_size)
