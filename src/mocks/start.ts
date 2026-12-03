import { worker } from "./browser";
import { commit, db, initMockDb, resetMockDb } from "./db";
import {
  clearScenario,
  getScenario,
  isScenario,
  SCENARIOS,
  setScenario,
  type ScenarioName,
} from "./scenario";

import type {
  NftUpdatedEvent,
  Order,
  OrderUpdatedEvent,
} from "@/contracts/api";
import type { RealtimeSocket } from "@/lib/realtime-client";
import { toNft } from "./mappers";
import {
  disconnectMockRealtimeClients,
  emitNftUpdated,
  emitOrderUpdated,
} from "./socket-io";
import { getApiAccessToken } from "@/lib/api-client";
import { onSessionEnd } from "@/lib/session";

interface UpdateNftEditionInput {
  nftId: string;
  editionId: string;
  priceEth?: string;
  availableQuantity?: number;
}

let probeSocket: RealtimeSocket | null = null;

const publishedNftEvents = new Map<string, NftUpdatedEvent>();
const publishedOrderEvents = new Map<string, OrderUpdatedEvent>();

function updateNftEdition(input: UpdateNftEditionInput): NftUpdatedEvent {
  const nft = db().nfts.find((item) => item.id === input.nftId);

  if (!nft) {
    throw new Error("NFT não encontrado.");
  }

  const edition = nft.editions.find((item) => item.id === input.editionId);

  if (!edition) {
    throw new Error("Edição não encontrada.");
  }

  if (input.priceEth === undefined && input.availableQuantity === undefined) {
    throw new Error("Informe priceEth ou availableQuantity.");
  }

  if (
    input.priceEth !== undefined &&
    (!/^\d+(?:\.\d{1,18})?$/.test(input.priceEth) ||
      !/[1-9]/.test(input.priceEth))
  ) {
    throw new Error(
      "Preço ETH inválido. Use uma string decimal positiva com até 18 casas.",
    );
  }

  if (
    input.availableQuantity !== undefined &&
    (!Number.isSafeInteger(input.availableQuantity) ||
      input.availableQuantity < 0)
  ) {
    throw new Error("A disponibilidade deve ser um inteiro não negativo.");
  }

  const priceChanged =
    input.priceEth !== undefined && edition.priceEth !== input.priceEth;

  const stockChanged =
    input.availableQuantity !== undefined &&
    edition.availableQuantity !== input.availableQuantity;

  // Não publica um evento se nada mudou.
  if (!priceChanged && !stockChanged) {
    throw new Error("Nenhum dado foi alterado.");
  }

  if (input.priceEth !== undefined) {
    edition.priceEth = input.priceEth;
  }

  if (input.availableQuantity !== undefined) {
    edition.availableQuantity = input.availableQuantity;
  }

  nft.version += 1;
  commit();

  const event: NftUpdatedEvent = {
    eventId: crypto.randomUUID(),
    resourceId: nft.id,
    version: nft.version,
    occurredAt: new Date().toISOString(),
    nft: toNft(nft),
  };

  publishedNftEvents.set(event.eventId, event);

  emitNftUpdated(event);

  console.info("[realtime:mock] nft.updated emitido:", event);

  return event;
}

function publishOrderEvent(order: Order, eventId?: string): OrderUpdatedEvent {
  const event = emitOrderUpdated(order, eventId);

  publishedOrderEvents.set(event.eventId, event);

  console.info("[realtime:mock] order.updated emitido:", event);

  return event;
}

interface EmitOrderUpdateInput {
  orderId: string;
  status: Order["status"];
  version: number;
}

function emitOrderUpdate(input: EmitOrderUpdateInput): OrderUpdatedEvent {
  const storedOrder = db().orders.find((order) => order.id === input.orderId);

  if (!storedOrder) {
    throw new Error("Pedido não encontrado.");
  }

  if (
    !Number.isSafeInteger(input.version) ||
    input.version <= storedOrder.version
  ) {
    throw new Error(
      "A versão do evento deve ser superior à versão persistida.",
    );
  }

  const simulatedOrder: Order = {
    ...structuredClone(storedOrder),
    status: input.status,
    version: input.version,
    updatedAt: new Date().toISOString(),
  };

  return publishOrderEvent(simulatedOrder);
}
declare global {
  interface Window {
    mocks?: {
      emitOrderUpdate: (input: EmitOrderUpdateInput) => OrderUpdatedEvent;
      replayOrderEvent: (eventId: string) => void;
      reset: (reload?: boolean) => Promise<void>;
      scenario: () => ScenarioName;
      scenarios: readonly ScenarioName[];
      setScenario: (name: string) => void;
      probeRealtime: () => Promise<void>;
      stopRealtimeProbe: () => void;
      updateNftEdition: (input: UpdateNftEditionInput) => NftUpdatedEvent;

      disconnectRealtimeClients: () => number;
      replayNftEvent: (eventId: string) => void;
    };
  }
}

export async function startMocks(): Promise<void> {
  await initMockDb();
  window.mocks = {
    reset: async (reload = true) => {
      clearScenario();
      publishedNftEvents.clear();
      publishedOrderEvents.clear();
      await resetMockDb();
      if (reload) window.location.reload();
    },
    scenario: getScenario,
    scenarios: SCENARIOS,
    setScenario: (name) => {
      if (!isScenario(name)) {
        throw new Error(
          `Cenário inválido: "${name}". Use um de: ${SCENARIOS.join(", ")}`,
        );
      }
      setScenario(name);
      console.info(`[mocks] Cenário ativo: ${name}`);
    },
    probeRealtime: async () => {
      const { createRealtimeSocket } = await import("@/lib/realtime-client");

      probeSocket?.disconnect();

      const socket = createRealtimeSocket(getApiAccessToken());

      probeSocket = socket;

      socket.on("connect", () => {
        console.info("[realtime:client] Conectado:", socket.id);
      });

      socket.on("connect_error", (error) => {
        console.error("[realtime:client] Erro de conexão:", error.message);
      });

      socket.on("disconnect", (reason) => {
        console.info("[realtime:client] Desconectado:", reason);
      });

      socket.on("nft.updated", (event) => {
        console.info("[realtime:client] nft.updated recebido:", event);
      });

      socket.on("order.updated", (event) => {
        console.info("[realtime:client] order.updated recebido:", event);
      });

      socket.connect();
    },

    stopRealtimeProbe: () => {
      probeSocket?.disconnect();
      probeSocket = null;
    },

    updateNftEdition,

    disconnectRealtimeClients: disconnectMockRealtimeClients,

    replayNftEvent: (eventId) => {
      const event = publishedNftEvents.get(eventId);

      if (!event) {
        throw new Error(
          "Evento não encontrado. Crie uma atualização primeiro.",
        );
      }

      emitNftUpdated(event);

      console.info(
        "[realtime:mock] Evento reproduzido:",
        event.eventId,
        event.version,
      );
    },
    emitOrderUpdate,

    replayOrderEvent: (eventId) => {
      const event = publishedOrderEvents.get(eventId);

      if (!event) {
        throw new Error("Evento de pedido não encontrado.");
      }

      emitOrderUpdated(event.order, event.eventId);

      console.info(
        "[realtime:mock] Evento de pedido reproduzido:",
        event.eventId,
        event.version,
      );
    },
  };
  onSessionEnd(() => {
    probeSocket?.disconnect();
    probeSocket = null;
  });
  await worker.start({ onUnhandledFrame: "bypass" });
}
