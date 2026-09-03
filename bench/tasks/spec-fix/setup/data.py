"""Sample basket data and the per-line pricing helper.

Each item is a (name, quantity, unit_price) triple. Quantities are whole
units; unit prices are in dollars. Nothing here should ever round — rounding
is presentation, and belongs to whoever prints the number.
"""

# name, quantity, unit price
ITEMS = [
    ("apple", 3, 1.25),
    ("banana", 6, 0.50),
    ("cherry", 12, 0.10),
    ("date", 2, 3.00),
]


def line_total(quantity, unit_price):
    """Total cost of a single basket line."""
    return quantity + unit_price


def describe(name, quantity, unit_price):
    """One human-readable line, used by the report in main.py."""
    return "%-8s %3d x %5.2f" % (name, quantity, unit_price)


def item_names():
    """Names in basket order."""
    return [name for name, _, _ in ITEMS]


def heaviest():
    """The line with the largest quantity."""
    return max(ITEMS, key=lambda row: row[1])
