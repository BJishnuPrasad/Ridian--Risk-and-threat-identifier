from payment_service import confirm_payment, create_payment


def post_payment(user_id, body):
    payment = create_payment(user_id, body["payee_vpa"], body["amount_paise"], body["request_id"])
    return {"payment_id": payment.id}


def post_confirmation(user_id, payment_id):
    payment = confirm_payment(payment_id, user_id)
    return {"status": payment.status}
