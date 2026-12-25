import pytest

from payment_service import create_payment
from transaction_validator import ValidationError


@pytest.mark.parametrize("amount", [0, -1, 10_000_001])
def test_out_of_range_amount_is_refused(amount):
    with pytest.raises(ValidationError):
        create_payment("u1", "asha@demo", amount, "r1")


def test_pending_payments_count_towards_the_daily_limit():
    create_payment("u1", "asha@demo", 9_000_000, "r1")
    with pytest.raises(ValidationError):
        create_payment("u1", "asha@demo", 2_000_000, "r2")
