import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginRequestDto {
  @ApiProperty({ example: 'agent' })
  @IsString()
  @IsNotEmpty({ message: 'Username este obligatoriu.' })
  @MinLength(2, { message: 'Username trebuie să aibă minim 2 caractere.' })
  @MaxLength(100, { message: 'Username nu poate depăși 100 de caractere.' })
  username: string;

  @ApiProperty({ example: 'secret123' })
  @IsString()
  @IsNotEmpty({ message: 'Parola este obligatorie.' })
  @MinLength(2, { message: 'Parola trebuie să aibă minim 2 caractere.' })
  @MaxLength(128, { message: 'Parola nu poate depăși 128 de caractere.' })
  password: string;
}

export class LoginResponseDto {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  token_type: string;
}

export class RegisterRequestDto {
  @ApiProperty({ example: 'agent01' })
  @IsString()
  @IsNotEmpty()
  username: string;

  @ApiProperty({ example: 'StrongPass123!' })
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  password: string;

  @ApiProperty({ example: 'agent01@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'USER' })
  @IsString()
  @IsNotEmpty()
  role: string;
}

export class UserResponseDto {
  id: string;
  email: string;
  username: string;
  roles: string[];
}
