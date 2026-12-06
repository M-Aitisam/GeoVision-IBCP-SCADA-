import asyncio
from app.db.database import AsyncSessionLocal
from sqlalchemy import text
from app.core.security import get_password_hash

async def reset_password():
    async with AsyncSessionLocal() as db:
        new_password = "GeoVisionAdmin@2026!"
        hashed = get_password_hash(new_password)
        
        await db.execute(
            text("UPDATE users SET hashed_password = :hash WHERE username = 'admin'"),
            {"hash": hashed}
        )
        await db.commit()
        print(f"✅ Success! Username: admin | Naya Password: {new_password}")

if __name__ == "__main__":
    asyncio.run(reset_password())