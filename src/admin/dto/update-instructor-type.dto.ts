import { IsIn } from 'class-validator';
import {
  INSTRUCTOR_TYPES,
  type InstructorType,
} from '../../instructors/instructor-type';

export class UpdateInstructorTypeDto {
  @IsIn(INSTRUCTOR_TYPES)
  instructorType!: InstructorType;
}
