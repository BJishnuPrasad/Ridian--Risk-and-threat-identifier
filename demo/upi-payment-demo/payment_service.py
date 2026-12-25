import uuid

from beneficiary_service import resolve_payee, verify_payee
from store import Payment, store
from transaction_validator import check_daily_limit, validate_amount


class PaymentError(Exception):
    pass


def find_by_request_id(user_id, request_id):
    return next((p for p in store.payments.values() if p.payer_id == user_id and p.request_id == request_id), None)


def create_payment(user_id, payee_vpa, amount_paise, request_id):
    existing = find_by_request_id(user_id, request_id)
    if existing:
        return existing
    validate_amount(amount_paise)
    check_daily_limit(user_id, amount_paise)
    payment = Payment(str(uuid.uuid4()), user_id, payee_vpa, resolve_payee(payee_vpa), amount_paise, request_id)
    store.payments[payment.id] = payment
    return payment


def payment_summary(payment_id):
    """What the app shows before it asks the user to confirm."""
    payment = store.payments[payment_id]
    return {"payee_name": payment.payee_name, "payee_vpa": payment.payee_vpa, "amount_paise": payment.amount_paise}


def confirm_payment(payment_id, user_id, confirmed, shown):
    payment = store.payments[payment_id]
    if payment.payer_id != user_id:
        raise PaymentError("This payment belongs to someone else")
    if payment.status != "pending":
        raise PaymentError("This payment is already finished")
    if shown != payment_summary(payment_id):
        raise PaymentError("The user has not seen the current payment details")
    if not confirmed:
        raise PaymentError("The user has not confirmed this payment")
    verify_payee(payment)
    validate_amount(payment.amount_paise)
    payment.status = "settled"
    return payment
