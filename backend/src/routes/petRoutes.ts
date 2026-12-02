import { Router } from 'express';
import type { PetProfileRecord, VaccinationRecord } from '../types';
import { AuthRequest, requireAuth } from '../middleware/auth';
import { auditLog } from '../middleware/logger';
import { syncUserProfileToFirestore } from '../services/firestoreSync';
import {
  sanitizeString,
  persistChanges,
  generateRecordId,
  resolveUserFromParam,
  petCreateSchema,
  petUpdateSchema,
  petWeightSchema,
  vaccinationCreateSchema,
  vaccinationUpdateSchema,
} from './authHelpers';

const router = Router();

const getPetManagementPayload = (user: {
  petProfiles?: PetProfileRecord[];
  medicineReminders?: unknown[];
  vaccinations?: VaccinationRecord[];
}) => ({
  pets: user.petProfiles || [],
  medicineReminders: user.medicineReminders || [],
  vaccinations: user.vaccinations || [],
});

router.get('/me/pet-management', requireAuth, async (req: AuthRequest, res) => {
  req.params.id = 'me';
  const user = await resolveUserFromParam(req, res);
  if (!user) return;
  return res.json(getPetManagementPayload(user));
});

router.get('/:id/pet-management', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;
  return res.json(getPetManagementPayload(user));
});

router.post('/:id/pets', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const parsed = petCreateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Invalid pet payload',
      details: parsed.error.errors.map((error) => ({
        field: error.path.join('.'),
        message: error.message,
      })),
    });
  }

  const payload = parsed.data;
  const now = new Date().toISOString();
  const weight = typeof payload.weight === 'number' ? Number(payload.weight.toFixed(2)) : undefined;

  const pet: PetProfileRecord = {
    id: generateRecordId(),
    name: sanitizeString(payload.name).slice(0, 80),
    type: payload.type,
    gender: payload.gender,
    breed: payload.breed ? sanitizeString(payload.breed).slice(0, 80) : undefined,
    birthDate: payload.birthDate,
    adoptionDate: payload.adoptionDate,
    weight,
    weightHistory: typeof weight === 'number' ? [{ date: now, weight }] : [],
    imageUrl: payload.imageUrl ? payload.imageUrl.slice(0, 250000) : undefined,
    color: payload.color ? sanitizeString(payload.color).slice(0, 60) : undefined,
    microchipId: payload.microchipId ? sanitizeString(payload.microchipId).slice(0, 80) : undefined,
    isNeutered: typeof payload.isNeutered === 'boolean' ? payload.isNeutered : undefined,
    allergies: Array.isArray(payload.allergies)
      ? payload.allergies.map((a) => sanitizeString(a).slice(0, 60)).filter(Boolean)
      : undefined,
    medicalNotes: payload.medicalNotes
      ? sanitizeString(payload.medicalNotes).slice(0, 1000)
      : undefined,
    favoriteFood: payload.favoriteFood
      ? sanitizeString(payload.favoriteFood).slice(0, 120)
      : undefined,
    activityLevel: payload.activityLevel,
    feedingSchedule: payload.feedingSchedule,
    createdAt: now,
    updatedAt: now,
  };

  user.petProfiles?.push(pet);
  user.updatedAt = now;
  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('PET_PROFILE_CREATED', user.id, { petId: pet.id });

  return res.status(201).json({ pet, ...getPetManagementPayload(user) });
});

router.patch('/:id/pets/:petId', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const parsed = petUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Invalid pet update payload',
      details: parsed.error.errors.map((error) => ({
        field: error.path.join('.'),
        message: error.message,
      })),
    });
  }

  const petId = sanitizeString(req.params.petId).slice(0, 80);
  const petIndex = (user.petProfiles || []).findIndex((pet) => pet.id === petId);
  if (petIndex === -1) {
    return res.status(404).json({ message: 'Pet not found' });
  }

  const updates = parsed.data;
  const currentPet = user.petProfiles![petIndex];
  const now = new Date().toISOString();

  const updatedWeight =
    typeof updates.weight === 'number' ? Number(updates.weight.toFixed(2)) : currentPet.weight;
  const nextWeightHistory =
    typeof updates.weight === 'number' && updates.weight !== currentPet.weight
      ? [...(currentPet.weightHistory || []), { date: now, weight: updatedWeight! }].slice(-120)
      : currentPet.weightHistory || [];

  const updatedPet: PetProfileRecord = {
    ...currentPet,
    name: updates.name ? sanitizeString(updates.name).slice(0, 80) : currentPet.name,
    type: updates.type || currentPet.type,
    breed:
      typeof updates.breed === 'string'
        ? sanitizeString(updates.breed).slice(0, 80)
        : currentPet.breed,
    gender: updates.gender || currentPet.gender,
    activityLevel: updates.activityLevel || currentPet.activityLevel,
    birthDate: updates.birthDate !== undefined ? updates.birthDate : currentPet.birthDate,
    adoptionDate:
      updates.adoptionDate !== undefined ? updates.adoptionDate : currentPet.adoptionDate,
    weight: updatedWeight,
    weightHistory: nextWeightHistory,
    imageUrl:
      typeof updates.imageUrl === 'string'
        ? updates.imageUrl.trim()
          ? updates.imageUrl.trim().slice(0, 250000)
          : undefined
        : currentPet.imageUrl,
    color:
      typeof updates.color === 'string'
        ? sanitizeString(updates.color).slice(0, 60)
        : currentPet.color,
    microchipId:
      typeof updates.microchipId === 'string'
        ? sanitizeString(updates.microchipId).slice(0, 80)
        : currentPet.microchipId,
    isNeutered:
      typeof updates.isNeutered === 'boolean' ? updates.isNeutered : currentPet.isNeutered,
    allergies: Array.isArray(updates.allergies)
      ? updates.allergies.map((a) => sanitizeString(a).slice(0, 60)).filter(Boolean)
      : currentPet.allergies,
    medicalNotes:
      typeof updates.medicalNotes === 'string'
        ? sanitizeString(updates.medicalNotes).slice(0, 1000)
        : currentPet.medicalNotes,
    favoriteFood:
      typeof updates.favoriteFood === 'string'
        ? sanitizeString(updates.favoriteFood).slice(0, 120)
        : currentPet.favoriteFood,
    feedingSchedule: updates.feedingSchedule ?? currentPet.feedingSchedule,
    updatedAt: now,
  };

  user.petProfiles![petIndex] = updatedPet;
  user.updatedAt = now;
  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('PET_PROFILE_UPDATED', user.id, { petId: updatedPet.id });

  return res.json({ pet: updatedPet, ...getPetManagementPayload(user) });
});

router.post('/:id/pets/:petId/weights', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const parsed = petWeightSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ message: 'Invalid weight payload' });
  }

  const petId = sanitizeString(req.params.petId).slice(0, 80);
  const petIndex = (user.petProfiles || []).findIndex((pet) => pet.id === petId);
  if (petIndex === -1) {
    return res.status(404).json({ message: 'Pet not found' });
  }

  const weight = Number(parsed.data.weight.toFixed(2));
  const now = new Date().toISOString();
  const pet = user.petProfiles![petIndex];

  pet.weight = weight;
  pet.weightHistory = [...(pet.weightHistory || []), { date: now, weight }].slice(-120);
  pet.updatedAt = now;
  user.petProfiles![petIndex] = pet;
  user.updatedAt = now;

  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('PET_WEIGHT_ADDED', user.id, { petId: pet.id });

  return res.status(201).json({ pet, ...getPetManagementPayload(user) });
});

router.delete('/:id/pets/:petId', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const petId = sanitizeString(req.params.petId).slice(0, 80);
  const beforeCount = (user.petProfiles || []).length;
  user.petProfiles = (user.petProfiles || []).filter((pet) => pet.id !== petId);

  if (user.petProfiles.length === beforeCount) {
    return res.status(404).json({ message: 'Pet not found' });
  }

  user.medicineReminders = (user.medicineReminders || []).filter(
    (reminder) => reminder.petId !== petId
  );
  user.vaccinations = (user.vaccinations || []).filter((vac) => vac.petId !== petId);
  user.updatedAt = new Date().toISOString();

  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('PET_PROFILE_DELETED', user.id, { petId });

  return res.json(getPetManagementPayload(user));
});

// ---------------- Vaccination CRUD Endpoints ----------------

router.post('/:id/vaccinations', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const parsed = vaccinationCreateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Invalid vaccination payload',
      details: parsed.error.errors.map((error) => ({
        field: error.path.join('.'),
        message: error.message,
      })),
    });
  }

  const payload = parsed.data;
  const hasPet = (user.petProfiles || []).some((pet) => pet.id === payload.petId);
  if (!hasPet) {
    return res.status(400).json({ message: 'Vaccination petId does not belong to this user' });
  }

  const vaccination: VaccinationRecord = {
    id: generateRecordId(),
    petId: payload.petId,
    vaccineName: sanitizeString(payload.vaccineName).slice(0, 120),
    dateGiven: payload.dateGiven,
    nextDueDate: payload.nextDueDate,
    vetName: payload.vetName ? sanitizeString(payload.vetName).slice(0, 120) : undefined,
    notes: payload.notes ? sanitizeString(payload.notes).slice(0, 400) : undefined,
    isCompleted: Boolean(payload.isCompleted),
  };

  user.vaccinations = [...(user.vaccinations || []), vaccination];
  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('VACCINATION_CREATED', user.id, {
    vaccinationId: vaccination.id,
    petId: vaccination.petId,
  });

  return res.status(201).json({ vaccination, ...getPetManagementPayload(user) });
});

router.patch('/:id/vaccinations/:vaccinationId', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const parsed = vaccinationUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Invalid vaccination update payload',
      details: parsed.error.errors.map((error) => ({
        field: error.path.join('.'),
        message: error.message,
      })),
    });
  }

  const vacId = sanitizeString(req.params.vaccinationId).slice(0, 80);
  const index = (user.vaccinations || []).findIndex((v) => v.id === vacId);
  if (index === -1) {
    return res.status(404).json({ message: 'Vaccination record not found' });
  }

  const current = user.vaccinations![index];
  const updates = parsed.data;
  const updated: VaccinationRecord = {
    ...current,
    vaccineName: updates.vaccineName
      ? sanitizeString(updates.vaccineName).slice(0, 120)
      : current.vaccineName,
    dateGiven: updates.dateGiven || current.dateGiven,
    nextDueDate: updates.nextDueDate || current.nextDueDate,
    vetName:
      typeof updates.vetName === 'string'
        ? sanitizeString(updates.vetName).slice(0, 120)
        : current.vetName,
    notes:
      typeof updates.notes === 'string'
        ? sanitizeString(updates.notes).slice(0, 400)
        : current.notes,
    isCompleted:
      typeof updates.isCompleted === 'boolean' ? updates.isCompleted : current.isCompleted,
  };

  user.vaccinations![index] = updated;
  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('VACCINATION_UPDATED', user.id, { vaccinationId: updated.id });

  return res.json({ vaccination: updated, ...getPetManagementPayload(user) });
});

router.post(
  '/:id/vaccinations/:vaccinationId/complete',
  requireAuth,
  async (req: AuthRequest, res) => {
    const user = await resolveUserFromParam(req, res);
    if (!user) return;

    const vacId = sanitizeString(req.params.vaccinationId).slice(0, 80);
    const index = (user.vaccinations || []).findIndex((v) => v.id === vacId);
    if (index === -1) {
      return res.status(404).json({ message: 'Vaccination record not found' });
    }

    const current = user.vaccinations![index];
    const now = new Date();
    const intervalDays =
      typeof req.body?.nextBoosterDays === 'number' &&
      req.body.nextBoosterDays >= 7 &&
      req.body.nextBoosterDays <= 1095
        ? Math.floor(req.body.nextBoosterDays)
        : 365;

    const nextDue = new Date(now);
    nextDue.setDate(nextDue.getDate() + intervalDays);

    const updated: VaccinationRecord = {
      ...current,
      dateGiven: now.toISOString(),
      nextDueDate: nextDue.toISOString(),
      isCompleted: true,
    };

    user.vaccinations![index] = updated;
    user.updatedAt = now.toISOString();
    await persistChanges(res);
    await syncUserProfileToFirestore(user);
    auditLog('VACCINATION_COMPLETED', user.id, { vaccinationId: updated.id });

    return res.json({ vaccination: updated, ...getPetManagementPayload(user) });
  }
);

router.delete('/:id/vaccinations/:vaccinationId', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  const vacId = sanitizeString(req.params.vaccinationId).slice(0, 80);
  const beforeCount = (user.vaccinations || []).length;
  user.vaccinations = (user.vaccinations || []).filter((v) => v.id !== vacId);

  if (user.vaccinations.length === beforeCount) {
    return res.status(404).json({ message: 'Vaccination record not found' });
  }

  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  await syncUserProfileToFirestore(user);
  auditLog('VACCINATION_DELETED', user.id, { vaccinationId: vacId });

  return res.json(getPetManagementPayload(user));
});

export default router;
