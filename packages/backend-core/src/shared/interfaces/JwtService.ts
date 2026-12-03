import { JwtPayload, SignOptions, VerifyOptions } from "jsonwebtoken";

export interface JwtService {
  sign(payload: object, secretOrPrivateKey: string, options?: SignOptions): string;
  verify(token: string, secretOrPublicKey: string, options?: VerifyOptions): JwtPayload;
  decode(token: string, options?: object): JwtPayload | null;
}