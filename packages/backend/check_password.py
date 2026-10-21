"""Diagnostic: verify which password matches the admin account."""
import asyncio
import re

import asyncpg
from dotenv import dotenv_values

from app.core.security import verify_password

url = re.sub(
    r'^postgresql\+asyncpg://',
    'postgresql://',
    dotenv_values('.env')['DATABASE_URL'],
)

PASSWORDS_TO_TEST = [
    'GeovisionAdmin@2026',
    'GeoVisionAdmin@2026',
    'GeovisionAdmin@2026!',
    'GeoVisionAdmin@2026!',
    'geovisionadmin@2026',
    'admin',
    'password',
    'Admin@2026',
    'Admin@123',
]


async def main():
    conn = await asyncpg.connect(url, statement_cache_size=0)

    row = await conn.fetchrow(
        "SELECT username, email, role, is_active, hashed_password "
        "FROM users WHERE username = $1",
        'admin',
    )

    if not row:
        print('NO admin user found!')
        await conn.close()
        return

    print('=== Admin user ===')
    print(f'  Username: {row[0]!r}')
    print(f'  Email:    {row[1]!r}')
    print(f'  Role:     {row[2]}')
    print(f'  Active:   {row[3]}')
    print(f'  Has hash: {bool(row[4])}')
    print()

    if not row[4]:
        print('No password set — cannot sign in with password.')
        await conn.close()
        return

    print('=== Testing passwords ===')
    matched = []
    for pwd in PASSWORDS_TO_TEST:
        try:
            if verify_password(pwd, row[4]):
                print(f'  MATCH:  {pwd!r}')
                matched.append(pwd)
            else:
                print(f'  no:     {pwd!r}')
        except Exception as exc:
            print(f'  ERROR:  {pwd!r} -> {exc}')

    print()
    if matched:
        print(f'Chalta hua password: {matched[0]!r}')
    else:
        print('Koi bhi password match nahi hua!')
        print()
        print('Reset karo:')
        print('  $env:ADMIN_PASSWORD = "GeovisionAdmin@2026"')
        print('  python scripts/create_admin.py --email admin@geovision.ai --username admin --role super_admin --reset-password')

    await conn.close()


asyncio.run(main())