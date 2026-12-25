from payment_service import confirm_payment, create_payment, payment_summary


def post_payment(user_id, body):
    """Prepares a payment and returns what the app has to show."""
    payment = create_payment(user_id, body["payee_vpa"], body["amount_paise"], body["request_id"])
    return {"payment_id": payment.id, "summary": payment_summary(payment.id)}


def post_confirmation(user_id, payment_id, body):
    payment = confirm_payment(payment_id, user_id, body["confirmed"], body["shown"])
    return {"status": payment.status}
