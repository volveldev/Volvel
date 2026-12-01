import { z } from "@volvel/sdk";
import { APPOINTMENT_STATES, CLINICS } from "./constants.ts";

export { APPOINTMENT_STATES, CLINICS, REASONS } from "./constants.ts";

/**
 * Fernhill Veterinary Group: three clinics in Portland, Oregon: Northside,
 * Riverside and Hilltop.
 *
 * Who sees what is decided by the tables' rules, not by the apps:
 *
 * - Front-desk staff are end users in a group named after their clinic's code.
 *   They see and change the rows whose `clinic` points to that clinic.
 * - Pet owners are end users with a `client_id` attribute. They read the rows
 *   whose `client` points to the client with that code.
 * - Practice managers and vets are members of the tenant. Their roles let them
 *   read everything.
 */

export const Clinic = z.enum(CLINICS);

export const AppointmentState = z.enum(APPOINTMENT_STATES);
