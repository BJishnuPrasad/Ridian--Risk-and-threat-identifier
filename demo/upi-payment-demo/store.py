"""Everything lives in memory. All users and addresses are made up."""
from dataclasses import dataclass, field


@dataclass
class User:
    id: str
    name: str
    mobile: str
    pin_hash: str
    daily_limit_paise: int = 10_000_000
    trusted_vpas: set = field(default_factory=set)


@dataclass
class Payment:
    id: str
    payer_id: str
    payee_vpa: str
    payee_name: str
    amount_paise: int
    request_id: str
    status: str = "pending"


@dataclass
class CollectRequest:
    id: str
    payer_id: str
    requester_vpa: str
    amount_paise: int
    status: str = "pending"


class Store:
    def __init__(self):
        self.reset()

    def reset(self):
        self.users = {}
        self.payments = {}
        self.collect_requests = {}
        # What the payment network says is behind each address.
        self.registry = {"asha@demo": "Asha Rao", "teashop@demo": "Corner Tea Shop", "power@demo": "City Power"}
        self.sessions = {}


store = Store()
