"""HTTP handlers. Each one takes a parsed request body and returns (status, body)."""

import authentication
import payment_service
import user_service


def post_login(body):
    user = user_service.find_user(body["user_id"])
    token = authentication.login(user, body["password"], body["code"])
    return 200, {"token": token}


def post_password_reset(body):
    user_service.change_password(body["user_id"], body["current_password"], body["new_password"])
    return 204, None


def post_payment(body):
    payment = payment_service.create_payment(body["user_id"], body["amount_pence"])
    return 201, {"id": payment.id}


def post_refund(body):
    payment = payment_service.refund_payment(body["payment_id"])
    return 200, {"id": payment.id, "status": payment.status}
