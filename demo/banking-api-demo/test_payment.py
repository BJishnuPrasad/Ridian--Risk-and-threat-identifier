import pytest

import payment_service
import user_service


@pytest.fixture(autouse=True)
def account():
    return user_service.register_user("u1", "sam@example.com", "+440000000000", "pw")


def test_payment_creation():
    payment = payment_service.create_payment("u1", 1250)
    assert payment.amount_pence == 1250


def test_payment_status():
    payment = payment_service.create_payment("u1", 1250)
    assert payment_service.payment_status(payment.id) == "settled"
