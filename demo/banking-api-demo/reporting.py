"""Monthly statements. Shares the repository but has nothing to do with sign-in."""


def format_statement(lines):
    return "\n".join(f"{name}: {amount / 100:.2f}" for name, amount in lines)
