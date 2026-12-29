/**
 * Entity name-pickers — thin wrappers over <Select> that self-fetch their options
 * so screens bind an id without the user ever pasting one. Each shows the human
 * name (with a disambiguating hint where useful) and yields the entity's id.
 */
import React from "react";
import { useQuery } from "urql";
import { latinDigits } from "../lib/financeInput";
import { Select } from "./ui";
import {
  TEACHERS_QUERY,
  ROOMS_QUERY,
  ACADEMIC_YEARS_QUERY,
  STAFF_QUERY,
  SUBJECTS_QUERY,
  TEACHER_AVAILABILITY_QUERY,
} from "../graphql/operations";
import { FINANCE_STUDENTS_QUERY } from "../graphql/finance";
import { STR, hrCategoryLabel, subjectLabel, bnNum } from "../lib/labels";
import { personName } from "../lib/personName";
import { friendlyError } from "../lib/errors";
import { yearOptionLabel } from "../lib/yearHandling";
import { useAuth } from "../auth/AuthContext";

/** Pick a staff member by name → yields the StaffProfile id (HR admin surfaces).
 *  Reads the manager-gated staff roster; the hint shows the HR category. */
export function StaffSelect({
  label,
  value,
  onChange,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
}): React.ReactElement {
  const [{ data }] = useQuery({ query: STAFF_QUERY, variables: {} });
  const options = (data?.staff ?? []).map((s) => ({
    label: personName(s),
    value: s.id,
    hint: hrCategoryLabel(s.category),
  }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={STR.hrSelectStaff}
      emptyText={STR.hrNoStaff}
      searchable
    />
  );
}

/** Pick a teacher by name → yields the teacher's User id. */
export function TeacherSelect({
  label,
  value,
  onChange,
  placeholder,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): React.ReactElement {
  const [{ data }] = useQuery({ query: TEACHERS_QUERY });
  const options = (data?.teachers ?? []).map((t) => ({
    label: t.name,
    value: t.id,
    hint: t.phone ?? undefined,
  }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={placeholder ?? STR.selectTeacher}
      emptyText={STR.noTeachers}
      searchable
    />
  );
}

/** Pick a covering teacher, free-first, for a SPECIFIC (date, period) meeting —
 *  PXG-1 (D-#268). Wraps the widened `teacherAvailability` read the same way
 *  `CoverManageScreen` already consumes it, so both the applicant's propose picker
 *  and the admin's override/direct-assign picker share one component. Excludes the
 *  caller themself and the absent teacher. */
export function AvailableTeacherSelect({
  label,
  date,
  periodNumber,
  absentTeacherUserId,
  value,
  onChange,
}: {
  label?: string;
  date: string;
  periodNumber: number;
  absentTeacherUserId?: string | null;
  value: string;
  onChange: (v: string) => void;
}): React.ReactElement {
  const { user } = useAuth();
  const [{ data }] = useQuery({
    query: TEACHER_AVAILABILITY_QUERY,
    variables: { date, periodNumber },
    pause: !date || !periodNumber,
  });
  const options = (data?.teacherAvailability ?? [])
    .filter((a) => a.teacherId !== user?.id && a.teacherId !== absentTeacherUserId)
    .map((a) => ({
      label: a.name,
      value: a.teacherId,
      hint: a.free ? STR.hrCoverFree : `${STR.hrCoverBusy} · ${bnNum(a.classCount)} ${STR.rtClassesToday}`,
    }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={STR.selectTeacher}
      emptyText={STR.noTeachers}
      searchable
    />
  );
}

/** Pick a room by name → yields the room id. */
export function RoomSelect({
  label,
  value,
  onChange,
  placeholder,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): React.ReactElement {
  const [{ data }] = useQuery({ query: ROOMS_QUERY });
  const options = (data?.rooms ?? []).map((r) => ({
    label: r.nameBn,
    value: r.id,
    hint: r.code,
  }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={placeholder ?? STR.selectRoom}
      emptyText={STR.noRooms}
    />
  );
}

/** Pick a subject by name → yields the subject id. */
export function SubjectSelect({
  label,
  value,
  onChange,
  placeholder,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): React.ReactElement {
  const [{ data }] = useQuery({ query: SUBJECTS_QUERY });
  const options = (data?.subjects ?? []).map((s) => ({
    label: subjectLabel(s.code),
    value: s.id,
  }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={placeholder ?? STR.selectSubject}
      emptyText={STR.noSubjects}
    />
  );
}

/** Pick an academic year → yields the year id. Auto-selects the current year while
 *  the value is still empty, so most screens land on the right year with no tap. */
export function AcademicYearSelect({
  label,
  value,
  onChange,
  variant = "auto",
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  /** "auto" (default) hides the picker on operational screens once the active year
   *  is applied (design-A); "filter" always shows it (reporting / search / history). */
  variant?: "auto" | "filter";
}): React.ReactElement | null {
  const [{ data }] = useQuery({ query: ACADEMIC_YEARS_QUERY });
  const years = data?.academicYears ?? [];
  React.useEffect(() => {
    if (value === "" && years.length > 0) {
      const current = years.find((y) => y.current) ?? years[0];
      onChange(current.id);
    }
  }, [years, value, onChange]);
  // Operational screens default to the active year silently — when there is only one
  // year (or none yet) there is nothing to choose, so the picker is hidden (design-A).
  // It returns only where switching matters: multiple years, or an explicit filter.
  if (variant === "auto" && years.length <= 1) return null;
  // YC-5: an earlier year reads "2026 (গত বছর)" so nobody mistakes it for the live one.
  const currentLabel = years.find((y) => y.current)?.label ?? null;
  const options = years.map((y) => ({ label: yearOptionLabel(y, currentLabel), value: y.id }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={STR.selectYear}
    />
  );
}

/** Pick a student by name or school ID → yields the Student's database id. Reads the finance-only
 *  lookup (name, class, school ID), so it needs no student-directory permission. */
export function FinanceStudentSelect({
  label,
  value,
  onChange,
  includeFeesNotStarted,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  /** Read-only fee history only: every other finance picker leaves these children out. */
  includeFeesNotStarted?: boolean;
}): React.ReactElement {
  const [{ data, error }] = useQuery({ query: FINANCE_STUDENTS_QUERY, variables: { includeFeesNotStarted }, requestPolicy: "cache-and-network" });
  const options = (data?.financeStudents ?? []).map((s) => ({
    label: [s.name, s.classNameBn, s.schoolId, s.active ? null : STR.finStudentInactive].filter(Boolean).join(" · "),
    value: s.id,
    hint: s.nameBn ?? undefined,
  }));
  return (
    <Select
      label={label}
      value={value === "" ? null : value}
      options={options}
      onChange={onChange}
      placeholder={STR.finPickStudent}
      emptyText={STR.finNone}
      error={error ? friendlyError(error) : undefined}
      searchable
      foldSearch={latinDigits}
    />
  );
}
