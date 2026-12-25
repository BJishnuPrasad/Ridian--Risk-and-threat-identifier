import uuid

from database import db
from models import Payment
from user_service import get_user


class PaymentError(Exception):
    pass


def create_payment(user_id, amount_pence):
    user = get_user(user_id)
    if user is None or not user.active:
        raise PaymentError("The account is not active")
    if amount_pence <= 0:
        raise PaymentError("The amount must be positive")
    payment = Payment(str(uuid.uuid4()), user_id, amount_pence, "settled")
    db.payments[payment.id] = payment
    db.commit()
    return payment


def payment_status(payment_id):
    return db.payments[payment_id].status


def refund_payment(payment_id):
    payment = db.payments[payment_id]
    payment.refunds.append(payment.amount_pence)
    payment.status = "refunded"
    db.commit()
    return payment
