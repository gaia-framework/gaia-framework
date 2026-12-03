import { ServicePurpose, UserType } from "../../../../user/domain/models/User.js";

export interface CreateUserDto {
  email: string;
  role: string;
  provider: string;
  name: string;
  type: UserType;
  servicePurpose?: ServicePurpose;
}
