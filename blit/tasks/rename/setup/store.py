"""Inventory helpers."""

ITEMS = [("bolt", 4), ("nut", 12), ("washer", 30)]


def fmt_row(name, count):
    """Render one inventory line."""
    return "%-8s %4d" % (name, count)


def total_count():
    return sum(count for _, count in ITEMS)
