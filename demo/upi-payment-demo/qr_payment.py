import hashlib
import hmac
from urllib.parse import parse_qs, urlsplit

from payment_service import create_payment

DEMO_QR_KEY = b"demo-only"


class QrError(Exception):
    pass


def sign_qr(vpa, amount_paise):
    return hmac.new(DEMO_QR_KEY, f"{vpa}|{amount_paise}".encode(), hashlib.sha256).hexdigest()


def verify_qr_signature(vpa, amount_paise, signature):
    if not hmac.compare_digest(signature, sign_qr(vpa, amount_paise)):
        raise QrError("This QR code has been changed")


def parse_qr(payload):
    values = parse_qs(urlsplit(payload).query)
    return values["pa"][0], int(values["am"][0]), values["sign"][0]


def pay_from_qr(user_id, payload, request_id):
    """Creates a pending payment. The user still has to confirm it."""
    vpa, amount_paise, signature = parse_qr(payload)
    verify_qr_signature(vpa, amount_paise, signature)
    return create_payment(user_id, vpa, amount_paise, request_id)
