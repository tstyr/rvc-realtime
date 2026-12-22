"""Exercise the native checkpoint reader without training weights."""

import collections
import pathlib
import pickle
import subprocess
import sys
import tempfile
import typing
import zipfile


def main(reader):
    cases = [
        (collections.OrderedDict, "collections OrderedDict", True),
        (typing.OrderedDict, "typing OrderedDict", True),
        (typing.Dict, "typing Dict", False),
    ]
    with tempfile.TemporaryDirectory() as folder:
        checkpoint = pathlib.Path(folder) / "metadata.pth"
        for reference, symbol, supported in cases:
            metadata = pickle.dumps({"mapping_type": reference}, protocol=2)
            module, name = symbol.split()
            if f"c{module}\n{name}\n".encode() not in metadata:
                raise RuntimeError(f"Fixture did not record {symbol}")
            with zipfile.ZipFile(checkpoint, "w") as archive:
                archive.writestr("model/data.pkl", metadata)
            result = subprocess.run(
                [reader, checkpoint], capture_output=True, text=True, check=False
            )
            if supported:
                if result.returncode != 0 or "META mapping_type <obj>" not in result.stdout:
                    raise RuntimeError(f"Expected metadata reference {symbol}: {result.stdout}")
            elif result.returncode != 1 or f"global '{symbol}' is not allowed" not in result.stdout:
                raise RuntimeError(f"Expected rejection of {symbol}: {result.stdout}")


if __name__ == "__main__":
    main(sys.argv[1])
