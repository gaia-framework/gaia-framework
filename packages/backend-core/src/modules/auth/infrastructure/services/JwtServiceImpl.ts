import jwt, { JwtPayload, SignOptions, VerifyOptions } from "jsonwebtoken";
import { JwtService } from "../../../../shared/interfaces/JwtService.js";

export class JwtServiceImpl implements JwtService {
  sign(payload: object, secretOrPrivateKey: string, options?: SignOptions): string {
    return jwt.sign(payload, secretOrPrivateKey, options);
  }

  verify(token: string, secretOrPublicKey: string, options?: VerifyOptions): JwtPayload {
    return jwt.verify(token, secretOrPublicKey, options) as JwtPayload;
  }

  decode(token: string, options?: object): JwtPayload | null {
    return jwt.decode(token, options) as JwtPayload | null;
  }
}