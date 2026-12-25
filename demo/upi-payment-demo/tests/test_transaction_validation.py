import pytest

from payment_service import create_payment
from transaction_validator import ValidationError


@pytest.mark.parametrize("amount", [0, -1, 10_000_001])
def test_out_of_range_amount_is_refused(amount):
    with pytest.raises(ValidationError):
        create_payment("u1", "asha@demo", amount, "r1")
