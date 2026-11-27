import pytest
from datetime import datetime, timedelta
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.user import User
from app.models.team import Team
from app.models.room import Room
from app.models.booking import Booking
from app.models.booking_approval import BookingApproval
from app.models.password_reset_request import PasswordResetRequest
from app.core.security import hash_password, create_access_token
from app.core.time_utils import get_authoritative_server_now


def get_token_headers(user: User) -> dict:
    token = create_access_token(data={"sub": str(user.id), "role": user.role, "username": user.username})
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def seed_data(db_session: Session):
    # Ensure team
    team = db_session.query(Team).first()
    if not team:
        team = Team(name="Mirage", is_active=True)
        db_session.add(team)
        db_session.flush()

    # Ensure room
    room = db_session.query(Room).first()
    if not room:
        room = Room(name="Main Studio", is_active=True)
        db_session.add(room)
        db_session.flush()

    # Ensure admin
    admin = db_session.query(User).filter(User.username == "admin").first()
    if not admin:
        admin = User(
            username="admin",
            email="admin@vitdance.ac.in",
            password_hash=hash_password("Admin@12345"),
            role="ADMIN",
            whatsapp_number="917010734009",
            is_active=True
        )
        db_session.add(admin)
        db_session.flush()

    # Ensure team head
    th = db_session.query(User).filter(User.username == "mirage_head").first()
    if not th:
        th = User(
            username="mirage_head",
            email=None,  # Optional email!
            password_hash=hash_password("TeamHead@123"),
            role="TEAM_HEAD",
            team_id=team.id,
            whatsapp_number="919876543210",
            is_active=True
        )
        db_session.add(th)
        db_session.flush()
    else:
        th.password_hash = hash_password("TeamHead@123")
        db_session.flush()

    db_session.commit()
    return {"team": team, "room": room, "admin": admin, "team_head": th}


def test_username_login_without_email(client: TestClient, seed_data):
    """Team head can log in using only username and password (email optional)."""
    resp = client.post("/api/auth/login", json={
        "username_or_email": "mirage_head",
        "password": "TeamHead@123"
    })
    assert resp.status_code == 200
    data = resp.json()
    assert data["user"]["username"] == "mirage_head"


def test_forgot_password_flow(client: TestClient, seed_data, db_session: Session):
    """Team head forgets password, contacts admin, and admin resolves with new password."""
    # 1. Team Head submits request from login screen
    resp = client.post("/api/auth/forgot-password", json={
        "username": "mirage_head",
        "contact_phone": "919876543210",
        "note": "Forgot my team head password"
    })
    assert resp.status_code == 200
    res_data = resp.json()
    assert "admin_whatsapp_url" in res_data
    assert "mirage_head" in res_data["admin_whatsapp_url"]
    req_id = res_data["request_id"]

    # 2. Admin lists password reset requests
    admin = seed_data["admin"]
    headers = get_token_headers(admin)
    list_resp = client.get("/api/admin/password-reset-requests?status=PENDING", headers=headers)
    assert list_resp.status_code == 200
    requests = list_resp.json()
    assert any(r["id"] == req_id and r["username"] == "mirage_head" for r in requests)

    # 3. Admin resolves request and resets password
    resolve_resp = client.post(
        f"/api/admin/password-reset-requests/{req_id}/resolve",
        json={"new_password": "NewSecretPassword@123", "notes": "Reset by admin"},
        headers=headers
    )
    assert resolve_resp.status_code == 200
    assert resolve_resp.json()["password_updated"] is True

    # 4. Team Head logs in with new password
    login_resp = client.post("/api/auth/login", json={
        "username_or_email": "mirage_head",
        "password": "NewSecretPassword@123"
    })
    assert login_resp.status_code == 200


def test_admin_cancel_anytime_with_reason_and_whatsapp_url(client: TestClient, seed_data, db_session: Session):
    """Admin can cancel an approved booking anytime and enter a reason; generates WhatsApp URL."""
    admin = seed_data["admin"]
    team = seed_data["team"]
    room = seed_data["room"]
    headers = get_token_headers(admin)

    # Create confirmed booking in the past/future
    now = get_authoritative_server_now()
    start_at = now + timedelta(hours=2)
    end_at = start_at + timedelta(hours=1)

    booking = Booking(
        team_id=team.id,
        room_id=room.id,
        created_by=admin.id,
        start_at=start_at,
        end_at=end_at,
        status="CONFIRMED",
        purpose="Practice"
    )
    db_session.add(booking)
    db_session.commit()
    db_session.refresh(booking)

    # Admin cancels with reason
    cancel_resp = client.post(
        f"/api/bookings/{booking.id}/cancel",
        json={"reason": "Emergency maintenance in Studio"},
        headers=headers
    )
    assert cancel_resp.status_code == 200
    c_data = cancel_resp.json()
    assert c_data["booking"]["status"] == "CANCELLED"
    assert c_data["booking"]["cancellation_reason"] == "Emergency maintenance in Studio"
    assert c_data["cancellation_whatsapp_url"] is not None
    assert "Emergency+maintenance" in c_data["cancellation_whatsapp_url"] or "Emergency%20maintenance" in c_data["cancellation_whatsapp_url"]


def test_admin_delete_booking_endpoint(client: TestClient, seed_data, db_session: Session):
    """Admin permanently deletes booking from database in Admin Console."""
    admin = seed_data["admin"]
    team = seed_data["team"]
    room = seed_data["room"]
    headers = get_token_headers(admin)

    now = get_authoritative_server_now()
    booking = Booking(
        team_id=team.id,
        room_id=room.id,
        created_by=admin.id,
        start_at=now + timedelta(hours=5),
        end_at=now + timedelta(hours=6),
        status="CONFIRMED"
    )
    db_session.add(booking)
    db_session.commit()
    db_session.refresh(booking)
    b_id = booking.id

    # Admin deletes
    del_resp = client.delete(f"/api/admin/bookings/{b_id}", headers=headers)
    assert del_resp.status_code == 200
    assert del_resp.json()["booking_id"] == b_id

    # Verify gone from DB
    assert db_session.query(Booking).filter(Booking.id == b_id).first() is None
