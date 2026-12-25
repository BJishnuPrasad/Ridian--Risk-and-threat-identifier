from store import store

MAX_PAYMENT_PAISE = 10_000_000


class ValidationError(Exception):
    pass


def validate_amount(amount_paise):
    if amount_paise <= 0 or amount_paise > MAX_PAYMENT_PAISE:
        raise ValidationError("The amount is out of range")


def check_daily_limit(user_id, amount_paise):
    spent = sum(p.amount_paise for p in store.payments.values() if p.payer_id == user_id and p.status in ("pending", "settled"))
    if spent + amount_paise > store.users[user_id].daily_limit_paise:
        raise ValidationError("This payment goes over the daily limit")
