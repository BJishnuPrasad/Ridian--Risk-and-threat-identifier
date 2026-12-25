from store import store


def format_receipt(payment_id):
    payment = store.payments[payment_id]
    return f"Paid INR {payment.amount_paise / 100:.2f} to {payment.payee_name}"
