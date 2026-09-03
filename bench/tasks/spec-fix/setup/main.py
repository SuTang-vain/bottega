"""Print a small report for the sample basket."""

from data import ITEMS, describe, line_total


def total():
    return sum(line_total(quantity, price) for _, quantity, price in ITEMS)


def report():
    lines = [describe(name, q, p) for name, q, p in ITEMS]
    return "\n".join(lines)


if __name__ == "__main__":
    print(report())
    print("total: %.2f" % total())
