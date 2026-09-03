from slug import slugify

cases = [
    ("Hello, World!", "hello-world"),
    ("  Spaces   everywhere  ", "spaces-everywhere"),
    ("Already-slugged", "already-slugged"),
    ("Ünicode? 123 ok", "nicode-123-ok"),
    ("!!!", ""),
]
for given, want in cases:
    got = slugify(given)
    assert got == want, "slugify(%r) == %r, wanted %r" % (given, got, want)
print("ok")
