// @ts-nocheck
import { randomUUID } from "crypto";
import { prisma } from "../../config/prisma";
import { CreateVehiculoInput, UpdateVehiculoInput } from "./vehiculos.schema";

export const VehiculosService = {
  async create(data: CreateVehiculoInput) {
    const now = new Date();
    return prisma.vehiculos.create({
      data: {
        ...data,
        id: randomUUID(),
        created_at: now,
        updated_at: now,
      },
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
          },
        },
      },
    });
  },

  async list() {
    return prisma.vehiculos.findMany({
      where: {
        deleted_at: null, // Solo vehículos no eliminados
      },
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
            estado: true,
          },
        },
      },
      orderBy: {
        created_at: "desc",
      },
    });
  },

  async findById(id: string) {
    return prisma.vehiculos.findFirst({
      where: { id, deleted_at: null },
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
            estado: true,
          },
        },
        servicio: {
          select: {
            id: true,
            estado: true,
            fecha_solicitud: true,
            origen_especifico: true,
            destino_especifico: true,
          },
        },
      },
    });
  },

  async update(id: string, data: UpdateVehiculoInput) {
    return prisma.vehiculos.update({
      where: { id },
      data,
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
          },
        },
      },
    });
  },

  async delete(id: string) {
    // Soft delete: solo actualiza deleted_at
    return prisma.vehiculos.update({
      where: { id },
      data: {
        deleted_at: new Date(),
      },
    });
  },

  async restore(id: string) {
    // Restaurar vehículo eliminado
    return prisma.vehiculos.update({
      where: { id },
      data: {
        deleted_at: null,
      },
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
          },
        },
      },
    });
  },

  async listDeleted() {
    // Listar solo vehículos eliminados
    return prisma.vehiculos.findMany({
      where: {
        deleted_at: {
          not: null,
        },
      },
      include: {
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
            telefono: true,
            estado: true,
          },
        },
      },
      orderBy: {
        deleted_at: "desc",
      },
    });
  },

  async findByPlaca(placa: string) {
    return prisma.vehiculos.findFirst({
      where: { placa, deleted_at: null },
      include: {
        conductores: true,
      },
    });
  },

  // Selectores operativos: excluyen únicamente vehículos retirados.
  async listBasicos() {
    return prisma.vehiculos.findMany({
      where: {
        deleted_at: null,
      },
      select: {
        id: true,
        placa: true,
        marca: true,
        modelo: true,
        clase_vehiculo: true,
        estado: true,
        conductores: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
      },
      orderBy: {
        placa: "asc",
      },
    });
  },
  // Operaciones masivas: Soft Delete
  async eliminarMasivo(ids: string[]) {
    return prisma.vehiculos.updateMany({
      where: {
        id: { in: ids },
      },
      data: {
        deleted_at: new Date(),
        updated_at: new Date(),
      },
    });
  },

  // Operaciones masivas: Restaurar
  async restaurarMasivo(ids: string[]) {
    return prisma.vehiculos.updateMany({
      where: {
        id: { in: ids },
      },
      data: {
        deleted_at: null,
        updated_at: new Date(),
      },
    });
  },
};
