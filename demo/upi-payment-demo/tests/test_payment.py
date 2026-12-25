from payment_service import confirm_payment, create_payment, payment_summary


def test_payment_settles():
    payment = create_payment("u1", "asha@demo", 5000, "r1")
    confirm_payment(payment.id, "u1", True, payment_summary(payment.id))
    assert payment.status == "settled"


def test_same_request_is_not_a_duplicate_payment():
    first = create_payment("u1", "asha@demo", 5000, "r1")
    assert create_payment("u1", "asha@demo", 5000, "r1") is first
