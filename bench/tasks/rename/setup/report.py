from store import ITEMS, fmt_row, total_count

if __name__ == "__main__":
    for name, count in ITEMS:
        print(fmt_row(name, count))
    print("total", total_count())
