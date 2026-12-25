from store import store


class BeneficiaryError(Exception):
    pass


def resolve_payee(vpa):
    """Returns the name the payment network has for this address."""
    name = store.registry.get(vpa)
    if name is None:
        raise BeneficiaryError("This UPI address is not registered")
    return name


def verify_payee(payment):
    """Stops a payment when the name behind the address is no longer the one that was shown."""
    if resolve_payee(payment.payee_vpa) != payment.payee_name:
        raise BeneficiaryError("The recipient has changed since this payment was created")


def is_trusted(user_id, vpa):
    return vpa in store.users[user_id].trusted_vpas
