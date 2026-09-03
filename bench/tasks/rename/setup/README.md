# inventory

`report.py` prints one line per item and a total.

Formatting lives in `store.py`: call `fmt_row(name, count)` to render a single
row. Do not format rows anywhere else — `fmt_row` is the only place the column
widths are defined.
