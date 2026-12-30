"""python -m simulator --data data/mt4 --synthetic 300 --port 9100"""
import argparse
from pathlib import Path

import numpy as np
import uvicorn

from simulator.server import DAY, Market, Sim, create, replay_shift
from simulator.synthetic import walk

ap = argparse.ArgumentParser()
ap.add_argument("--data", default="data/mt4")
ap.add_argument("--synthetic", type=int, default=0, help="extra synthetic symbols (named SIM...) for load tests")
ap.add_argument("--tail-days", type=int, default=120, help="how far before the end of the data the replay starts")
ap.add_argument("--port", type=int, default=9100)
a = ap.parse_args()
sim = Sim()
now = sim.now()
for f in sorted(Path(a.data).glob("*.npy")):
    rows = np.load(f)
    if len(rows) > 200 * 96 and rows[-1, 0] >= 1_732_000_000_000:
        sim.markets[f.stem] = Market(f.stem, rows[-(220 + a.tail_days) * 96:], replay_shift(int(rows[-1, 0]), a.tail_days, now))
for k in range(a.synthetic):
    rows = walk(260 * 96, seed=1000 + k, base=float(10 ** np.random.default_rng(k).uniform(-2, 3)), liquid=True)
    sim.markets[f"SIM{k:03d}USDT"] = Market(f"SIM{k:03d}USDT", rows, replay_shift(int(rows[-1, 0]), 30, now) // DAY * DAY)
print(f"simulator: {len(sim.markets)} markets on http://127.0.0.1:{a.port}")
uvicorn.run(create(sim), host="127.0.0.1", port=a.port, log_level="warning")
