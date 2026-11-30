'use strict';

const config = require('config');

const queueConfig = config.get('queue');
const { connectionType } = queueConfig;

if (!connectionType || (connectionType !== 'redis' && connectionType !== 'redisCluster')) {
    throw new Error(
        `connectionType '${connectionType}' is not supported, use 'redis' or 'redisCluster' for the queue.connectionType setting`
    );
}

const redisConfig = queueConfig[`${connectionType}Connection`];
const configuredProtocol = redisConfig.options && redisConfig.options.protocol;
const protocol = configuredProtocol === undefined ? 2 : Number(configuredProtocol);

if (protocol !== 2 && protocol !== 3) {
    throw new Error(`Redis protocol '${configuredProtocol}' is not supported, use 2 or 3 for REDIS_PROTOCOL`);
}

const connectionDetails = {
    redisOptions: {
        password: redisConfig.options && redisConfig.options.password,
        tls: redisConfig.options ? redisConfig.options.tls : false,
        // ioredis 6 defaults to RESP3. Keep RESP2 unless explicitly configured.
        protocol,
        // Redis 5 does not support CLIENT SETINFO (added in Redis 7.2).
        disableClientInfo: true
    }
};

let queueNamespace;

// for redisCluster config
if (connectionType === 'redisCluster') {
    connectionDetails.redisClusterHosts = redisConfig.hosts;
    connectionDetails.slotsRefreshTimeout = parseInt(redisConfig.slotsRefreshTimeout, 10);
    // NOTE: node-resque has an issue  in multi-key operation for Redis Cluster
    // https://github.com/actionhero/node-resque/issues/786
    // so we have to set the namespace option with a hash tag so that the resque's keys are set in the same slots in Redis Cluster
    // https://redis.io/docs/manual/scaling/#redis-cluster-data-sharding
    queueNamespace = 'resque:{screwdriver-resque}';
} else {
    // for non-cluster redis config
    connectionDetails.redisOptions.host = redisConfig.host;
    connectionDetails.redisOptions.port = redisConfig.port;
    connectionDetails.redisOptions.database = redisConfig.database;
    queueNamespace = 'resque';
}

const queuePrefix = queueConfig.prefix || '';

const runningJobsPrefix = `${queuePrefix}running_job_`;
const waitingJobsPrefix = `${queuePrefix}waiting_job_`;

module.exports = {
    connectionDetails,
    queueNamespace,
    queuePrefix,
    runningJobsPrefix,
    waitingJobsPrefix
};
