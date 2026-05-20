import { TOTP, generateSecret as otpGenerateSecret } from "otplib";

const totp = new TOTP();

export function generateSecret(): string {
  return otpGenerateSecret();
}

export function generateUri(email: string, issuer: string, secret: string): string {
  return totp.keyuri(email, issuer, secret);
}

export function verifyCode(code: string, secret: string): boolean {
  return totp.verify({ token: code, secret });
}
