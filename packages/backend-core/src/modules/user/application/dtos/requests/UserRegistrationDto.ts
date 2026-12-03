export interface UserRegistrationDto {
  email: string;
  password: string;
  name?: string;
  provider?: string;
}