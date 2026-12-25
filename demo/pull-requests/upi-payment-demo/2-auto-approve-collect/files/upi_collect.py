import uuid

from beneficiary_service import is_trusted, resolve_payee
from payment_service import confirm_payment, create_payment, payment_summary
from store import CollectRequest, store


class CollectError(Exception):
    pass


def receive_collect_request(payer_id, requester_vpa, amount_paise):
    request = CollectRequest(str(uuid.uuid4()), payer_id, requester_vpa, amount_paise)
    store.collect_requests[request.id] = request
    return request


def auto_pay_collect_request(payer_id, requester_vpa, amount_paise):
    """Pays a request from a saved contact as soon as it arrives."""
    request = receive_collect_request(payer_id, requester_vpa, amount_paise)
    if is_trusted(payer_id, requester_vpa):
        approve_collect_request(request.id, payer_id, confirmed=True)
    return request


def collect_summary(request_id):
    request = store.collect_requests[request_id]
    warning = None if is_trusted(request.payer_id, request.requester_vpa) else "You have not paid this address before"
    return {
        "payee_name": resolve_payee(request.requester_vpa),
        "amount_paise": request.amount_paise,
        "message": "Approving this will send money from your account",
        "warning": warning,
    }


def approve_collect_request(request_id, user_id, confirmed):
    request = store.collect_requests[request_id]
    if request.payer_id != user_id:
        raise CollectError("This request was sent to someone else")
    if request.status != "pending":
        raise CollectError("This request is already finished")
    if not confirmed:
        raise CollectError("The user has not approved this request")
    if not is_trusted(user_id, request.requester_vpa) and confirmed != "confirmed_after_warning":
        raise CollectError("The user has not seen the warning for this sender")
    payment = create_payment(user_id, request.requester_vpa, request.amount_paise, f"collect-{request.id}")
    confirm_payment(payment.id, user_id, confirmed, payment_summary(payment.id))
    request.status = "paid"
    return payment
