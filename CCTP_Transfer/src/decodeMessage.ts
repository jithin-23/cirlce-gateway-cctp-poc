import { ethers } from "ethers";

// ============================================================================
// Types
// ============================================================================

export interface DecodedMessageV2 {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  nonce: string;
  sender: string;
  recipient: string;
  destinationCaller: string;
  minFinalityThreshold: number;
  finalityThresholdExecuted: number;
  messageBody: string;
  messageBodyDecoded?: DecodedBurnMessageV2;
}

export interface DecodedBurnMessageV2 {
  version: number;
  burnToken: string;
  mintRecipient: string;
  amount: string;
  amountFormatted: string;
  messageSender: string;
  maxFee: string;
  maxFeeFormatted: string;
  feeExecuted: string;
  feeExecutedFormatted: string;
  expirationBlock: string;
  expirationInfo: string;
  hookData?: string;
}

// ============================================================================
// Message Decoder
// ============================================================================

export class CCTPMessageDecoder {
  /**
   * Decode a CCTP V2 Message
   * @param messageHex The message bytes as hex string (with or without 0x prefix)
   * @returns Decoded message structure
   */
  static decodeMessage(messageHex: string): DecodedMessageV2 {
    // Ensure hex prefix
    const message = messageHex.startsWith("0x") ? messageHex : `0x${messageHex}`;
    const messageBytes = ethers.utils.arrayify(message);

    // Validate minimum length
    if (messageBytes.length < 148) {
      throw new Error(
        `Invalid message: too short (${messageBytes.length} bytes, minimum 148)`
      );
    }

    // Extract fields according to MessageV2 format
    const decoded: DecodedMessageV2 = {
      version: this.readUint32(messageBytes, 0),
      sourceDomain: this.readUint32(messageBytes, 4),
      destinationDomain: this.readUint32(messageBytes, 8),
      nonce: ethers.utils.hexlify(messageBytes.slice(12, 44)),
      sender: ethers.utils.hexlify(messageBytes.slice(44, 76)),
      recipient: ethers.utils.hexlify(messageBytes.slice(76, 108)),
      destinationCaller: ethers.utils.hexlify(messageBytes.slice(108, 140)),
      minFinalityThreshold: this.readUint32(messageBytes, 140),
      finalityThresholdExecuted: this.readUint32(messageBytes, 144),
      messageBody: ethers.utils.hexlify(messageBytes.slice(148)),
    };

    // Try to decode the message body as a BurnMessage
    try {
      decoded.messageBodyDecoded = this.decodeBurnMessage(decoded.messageBody);
    } catch (error) {
      // Message body is not a BurnMessage, or decoding failed
      console.warn("Could not decode message body as BurnMessage:", error);
    }

    return decoded;
  }

  /**
   * Decode a BurnMessage (the message body for token transfers)
   * @param burnMessageHex The burn message bytes as hex string
   * @returns Decoded burn message structure
   */
  static decodeBurnMessage(burnMessageHex: string): DecodedBurnMessageV2 {
    const burnMessage = burnMessageHex.startsWith("0x")
      ? burnMessageHex
      : `0x${burnMessageHex}`;
    const burnMessageBytes = ethers.utils.arrayify(burnMessage);

    // Validate minimum length (all fields before hookData = 228 bytes)
    if (burnMessageBytes.length < 228) {
      throw new Error(
        `Invalid burn message: too short (${burnMessageBytes.length} bytes, minimum 228)`
      );
    }

    const version = this.readUint32(burnMessageBytes, 0);
    const burnToken = ethers.utils.hexlify(burnMessageBytes.slice(4, 36));
    const mintRecipient = ethers.utils.hexlify(burnMessageBytes.slice(36, 68));
    const amount = ethers.BigNumber.from(burnMessageBytes.slice(68, 100));
    const messageSender = ethers.utils.hexlify(burnMessageBytes.slice(100, 132));
    const maxFee = ethers.BigNumber.from(burnMessageBytes.slice(132, 164));
    const feeExecuted = ethers.BigNumber.from(burnMessageBytes.slice(164, 196));
    const expirationBlock = ethers.BigNumber.from(burnMessageBytes.slice(196, 228));
    const hookData =
      burnMessageBytes.length > 228
        ? ethers.utils.hexlify(burnMessageBytes.slice(228))
        : undefined;

    // Determine expiration info
    let expirationInfo: string;
    if (expirationBlock.eq(0)) {
      expirationInfo = "No expiration (Standard Transfer)";
    } else {
      expirationInfo = `Expires at destination block ${expirationBlock.toString()} (Fast Transfer)`;
    }

    return {
      version,
      burnToken,
      mintRecipient,
      amount: amount.toString(),
      amountFormatted: ethers.utils.formatUnits(amount, 6), // USDC has 6 decimals
      messageSender,
      maxFee: maxFee.toString(),
      maxFeeFormatted: ethers.utils.formatUnits(maxFee, 6),
      feeExecuted: feeExecuted.toString(),
      feeExecutedFormatted: ethers.utils.formatUnits(feeExecuted, 6),
      expirationBlock: expirationBlock.toString(),
      expirationInfo,
      hookData,
    };
  }

  /**
   * Get human-readable address from bytes32
   * @param bytes32Address Address in bytes32 format
   * @returns Ethereum address (0x...)
   */
  static bytes32ToAddress(bytes32Address: string): string {
    // Remove 0x prefix if present
    const hex = bytes32Address.startsWith("0x")
      ? bytes32Address.slice(2)
      : bytes32Address;

    // Extract last 20 bytes (40 hex characters)
    const addressHex = hex.slice(-40);

    return ethers.utils.getAddress(`0x${addressHex}`);
  }

  /**
   * Format decoded message for display
   * @param decoded Decoded message
   * @returns Formatted string
   */
  static formatMessage(decoded: DecodedMessageV2): string {
    const lines = [
      "=".repeat(70),
      "CCTP V2 Message",
      "=".repeat(70),
      `Version: ${decoded.version}`,
      `Source Domain: ${decoded.sourceDomain}`,
      `Destination Domain: ${decoded.destinationDomain}`,
      `Nonce: ${decoded.nonce}`,
      `Sender: ${decoded.sender}`,
      `  → Address: ${this.bytes32ToAddress(decoded.sender)}`,
      `Recipient: ${decoded.recipient}`,
      `  → Address: ${this.bytes32ToAddress(decoded.recipient)}`,
      `Destination Caller: ${decoded.destinationCaller}`,
      decoded.destinationCaller ===
      "0x0000000000000000000000000000000000000000000000000000000000000000"
        ? "  → Anyone can receive"
        : `  → Address: ${this.bytes32ToAddress(decoded.destinationCaller)}`,
      `Min Finality Threshold: ${decoded.minFinalityThreshold} (${
        decoded.minFinalityThreshold === 1000
          ? "Fast Transfer"
          : "Standard Transfer"
      })`,
      `Finality Threshold Executed: ${decoded.finalityThresholdExecuted}`,
      "",
    ];

    if (decoded.messageBodyDecoded) {
      const burn = decoded.messageBodyDecoded;
      lines.push(
        "-".repeat(70),
        "Burn Message (Message Body)",
        "-".repeat(70),
        `Version: ${burn.version}`,
        `Burn Token: ${burn.burnToken}`,
        `  → Address: ${this.bytes32ToAddress(burn.burnToken)}`,
        `Mint Recipient: ${burn.mintRecipient}`,
        `  → Address: ${this.bytes32ToAddress(burn.mintRecipient)}`,
        `Amount: ${burn.amount} (${burn.amountFormatted} USDC)`,
        `Message Sender: ${burn.messageSender}`,
        `  → Address: ${this.bytes32ToAddress(burn.messageSender)}`,
        `Max Fee: ${burn.maxFee} (${burn.maxFeeFormatted} USDC)`,
        `Fee Executed: ${burn.feeExecuted} (${burn.feeExecutedFormatted} USDC)`,
        `Expiration Block: ${burn.expirationBlock}`,
        `  → ${burn.expirationInfo}`
      );

      if (burn.hookData) {
        lines.push(`Hook Data: ${burn.hookData}`);
      } else {
        lines.push(`Hook Data: None`);
      }
    } else {
      lines.push(
        "-".repeat(70),
        "Message Body (Raw)",
        "-".repeat(70),
        decoded.messageBody
      );
    }

    lines.push("=".repeat(70));
    return lines.join("\n");
  }

  /**
   * Read a uint32 from byte array at given offset
   */
  private static readUint32(bytes: Uint8Array, offset: number): number {
    return new DataView(bytes.buffer, bytes.byteOffset).getUint32(
      offset,
      false
    );
  }
}

// ============================================================================
// Convenience Functions
// ============================================================================

/**
 * Decode and display a CCTP message
 * @param messageHex Message bytes as hex string
 */
export function decodeAndDisplayMessage(messageHex: string): void {
  try {
    const decoded = CCTPMessageDecoder.decodeMessage(messageHex);
    console.log(CCTPMessageDecoder.formatMessage(decoded));
  } catch (error) {
    console.error("Failed to decode message:", error);
  }
}

/**
 * Decode message from attestation data
 * @param attestationData The attestation data from API
 */
export function decodeFromAttestation(attestationData: {
  message: string;
  attestation: string;
}): DecodedMessageV2 {
  return CCTPMessageDecoder.decodeMessage(attestationData.message);
}

// Test with your example message
decodeAndDisplayMessage(
  "0x00000001000000060000000003ce0ddea943fe9dadaa3b46202f901792fc82a159290d4cd82bcf413e0e384f0000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000003e8000003e800000001000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000ee715d43bb8813b45624bc8d871d85f056d2e4c400000000000000000000000000000000000000000000000000000000000186a0000000000000000000000000ee715d43bb8813b45624bc8d871d85f056d2e4c4000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000092d09d"
);


/**
 * @title MessageV2 Library
 * @notice Library for formatted v2 messages used by Relayer and Receiver.
 *
 * @dev The message body is dynamically-sized to support custom message body
 * formats. Other fields must be fixed-size to avoid hash collisions.
 * Each other input value has an explicit type to guarantee fixed-size.
 * Padding: uintNN fields are left-padded, and bytesNN fields are right-padded.
 *
 * Field                        Bytes      Type       Index
 * version                      4          uint32     0
 * sourceDomain                 4          uint32     4
 * destinationDomain            4          uint32     8
 * nonce                        32         bytes32    12
 * sender                       32         bytes32    44
 * recipient                    32         bytes32    76
 * destinationCaller            32         bytes32    108
 * minFinalityThreshold         4          uint32     140
 * finalityThresholdExecuted    4          uint32     144
 * messageBody                  dynamic    bytes      148
 * @dev Differences from v1:
 * - Nonce is now bytes32 (vs. uint64)
 * - minFinalityThreshold added
 * - finalityThresholdExecuted added
 **/

/**
 * @title BurnMessageV2 Library
 * @notice Library for formatted V2 BurnMessages used by TokenMessengerV2.
 * @dev BurnMessageV2 format:
 * Field                 Bytes      Type       Index
 * version               4          uint32     0
 * burnToken             32         bytes32    4
 * mintRecipient         32         bytes32    36
 * amount                32         uint256    68
 * messageSender         32         bytes32    100
 * maxFee                32         uint256    132
 * feeExecuted           32         uint256    164
 * expirationBlock       32         uint256    196
 * hookData              dynamic    bytes      228
 * @dev Additions from v1:
 * - maxFee
 * - feeExecuted
 * - expirationBlock
 * - hookData
 **/