# Phone OTP authentication setup

The student website now uses passwordless phone authentication through Supabase Auth.

## Required Supabase dashboard setup

1. Open the production Supabase project for Learn With Alpha.
2. Go to **Authentication → Providers → Phone** and enable Phone provider.
3. Configure a supported SMS provider and its credentials in the Supabase dashboard. Do not put SMS provider secrets in frontend code, GitHub, or chat.
4. Set appropriate SMS OTP expiry and rate limits. Keep abuse protection enabled.
5. Add the production website URL and any required redirect URLs under **Authentication → URL Configuration**.
6. Test a new signup with a phone number you control, then test logout and login using the same number.

## New student flow

- Signup asks for full name and mobile number, sends an SMS OTP, and creates the new student account after OTP verification.
- Login asks for mobile number and SMS OTP.
- There is no student password, email login, forgot-password flow, or existing-account migration screen.
- Admin authentication is intentionally unchanged.

## Important

The code change alone cannot send SMS. Phone provider and SMS gateway configuration must be completed in Supabase before production users can receive OTPs. Never expose provider credentials in browser code.
