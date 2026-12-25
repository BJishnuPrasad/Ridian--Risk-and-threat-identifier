import pytest

from qr_payment import QrError, pay_from_qr, sign_qr


def test_qr_creates_a_pending_payment():
    payload = f"upi://pay?pa=teashop@demo&am=1500&sign={sign_qr('teashop@demo', 1500)}"
    assert pay_from_qr("u1", payload, "q1").status == "pending"


def test_tampered_qr_destination_is_refused():
    payload = f"upi://pay?pa=asha@demo&am=1500&sign={sign_qr('teashop@demo', 1500)}"
    with pytest.raises(QrError):
        pay_from_qr("u1", payload, "q1")
