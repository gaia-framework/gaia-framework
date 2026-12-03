#!/bin/bash
exec jupyter kernel --ip 0.0.0.0 --port 8888 --KernelManager.transport='tcp'