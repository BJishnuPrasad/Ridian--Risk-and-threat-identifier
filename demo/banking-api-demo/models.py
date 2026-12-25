from dataclasses import dataclass, field


@dataclass
class User:
    id: str
    email: str
    mobile: str
    password: str = ""
    active: bool = True
    login_otp: str | None = None


@dataclass
class Payment:
    id: str
    user_id: str
    amount_pence: int
    status: str = "pending"
    refunds: list = field(default_factory=list)
