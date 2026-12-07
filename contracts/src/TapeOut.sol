// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IProcessor {
    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory);
    function netlist(uint256 id) external view returns (bytes memory);
    function circuitInfo(uint256 id) external view returns (uint32, uint32, uint32, uint32);
}

interface IUSDT0 {
    function balanceOf(address account) external view returns (uint256);
}

library Stablecoin {
    uint256 internal constant CENT = 10_000;

    function send(address token, address to, uint256 amount) internal {
        call(token, abi.encodeWithSignature("transfer(address,uint256)", to, amount));
    }

    function pull(address token, address from, address to, uint256 amount) internal {
        call(token, abi.encodeWithSignature("transferFrom(address,address,uint256)", from, to, amount));
    }

    function call(address token, bytes memory data) private {
        (bool ok, bytes memory result) = token.call(data);
        require(ok && (result.length == 0 || abi.decode(result, (bool))), "USDT0 transfer failed");
    }
}

library TapeOut {
    function eval(IProcessor processor, uint256 id, uint256 input, uint256 inputBytes, uint256 outputBits)
        internal
        view
        returns (uint256 result)
    {
        bytes memory packed = new bytes(inputBytes);
        for (uint256 i; i < inputBytes; ++i) {
            packed[i] = bytes1(uint8(input >> (8 * i)));
        }
        bytes memory output = processor.eval(id, packed);
        require(output.length == (outputBits + 7) / 8, "Invalid chip output length");
        for (uint256 i; i < output.length; ++i) {
            result |= uint256(uint8(output[i])) << (8 * i);
        }
        require(result < (1 << outputBits), "Invalid chip output bits");
    }

    function packPolicy(uint256 amount, uint256 spent, uint256 spentNew, bool approved, uint256 hour)
        internal
        pure
        returns (uint256)
    {
        return saturate(amount) | (saturate(spent) << 16) | (saturate(spentNew) << 32) | (approved ? 1 << 48 : 0)
            | (hour << 49);
    }

    function saturate(uint256 cents) private pure returns (uint256) {
        return cents > type(uint16).max ? type(uint16).max : cents;
    }
}

abstract contract NonReentrant {
    uint256 private entered;

    // The lock is read in assembly so its release is not treated as a stale write after the body.
    modifier nonReentrant() {
        uint256 active;
        assembly ("memory-safe") {
            active := sload(entered.slot)
        }
        require(active == 0, "Reentrant call");
        entered = 1;
        _;
        entered = 0;
    }
}
