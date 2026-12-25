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


def test_partial_refund():
    payment = payment_service.create_payment("u1", 1000)
    payment_service.refund_payment(payment.id, 400)
    assert payment_service.refundable_amount(payment) == 600
    assert payment.status == "partially_refunded"


def test_refund_cannot_exceed_the_payment():
    payment = payment_service.create_payment("u1", 1000)
    with pytest.raises(payment_service.PaymentError):
        payment_service.refund_payment(payment.id, 1001)
