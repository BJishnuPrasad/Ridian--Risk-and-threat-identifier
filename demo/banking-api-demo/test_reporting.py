from reporting import format_statement


def test_format_statement():
    assert format_statement([("Rent", 90000)]) == "Rent: 900.00"
