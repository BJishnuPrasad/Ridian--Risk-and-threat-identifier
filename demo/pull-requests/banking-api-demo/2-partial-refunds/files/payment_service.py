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


def refundable_amount(payment):
    return payment.amount_pence - sum(payment.refunds)


def refund_payment(payment_id, amount_pence=None):
    payment = db.payments[payment_id]
    remaining = refundable_amount(payment)
    amount = remaining if amount_pence is None else amount_pence
    if amount <= 0 or amount > remaining:
        raise PaymentError("The refund is more than the amount left")
    payment.refunds.append(amount)
    payment.status = "refunded" if amount == remaining else "partially_refunded"
    db.commit()
    return payment
