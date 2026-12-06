// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// Receiver for the fork rehearsal. Transistor mint and tape-out use safe token callbacks.
contract ForkActor {
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function run(address target, bytes calldata data) external payable returns (bytes memory result) {
        (bool ok, bytes memory returned) = target.call{value: msg.value}(data);
        require(ok, "Fork call failed");
        return returned;
    }
}
