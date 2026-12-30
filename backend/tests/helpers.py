from app.market.candles import resample
from app.quant.features import Frame
from simulator.synthetic import T0, walk

__all__ = ["T0", "frame", "walk"]


def frame(rows, tf="15"):
    return Frame(tf, rows, resample(rows, tf, "60"), resample(rows, tf, "240"))
