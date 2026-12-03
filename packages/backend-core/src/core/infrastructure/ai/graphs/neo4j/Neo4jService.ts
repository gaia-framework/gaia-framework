import { inject, injectable } from "inversify";
import neo4j from "neo4j-driver";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../di/types.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";

@injectable()
export class Neo4jService {
  private driver?: neo4j.Driver;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) { }

  // Neo4j settings are only required when the knowledge graph is enabled, so they are read on first use.
  private getDriver(): neo4j.Driver {
    this.driver ??= neo4j.driver(
      this.configService.getString('knowledgeGraph.neo4j.uri'),
      neo4j.auth.basic(this.configService.getString('knowledgeGraph.neo4j.username'), this.configService.getString('knowledgeGraph.neo4j.password'))
    );

    return this.driver;
  }

  async ensureConstraints() {
    const session = this.getDriver().session();
    try {
      await session.run(`
        CREATE CONSTRAINT unique_user_id IF NOT EXISTS
        FOR (u:User) REQUIRE u.id IS UNIQUE;
      `);
      await session.run(`
        CREATE CONSTRAINT ent_owner_name IF NOT EXISTS
        FOR (e:Entity) REQUIRE (e.ownerId, e.name) IS UNIQUE;
      `);
      this.loggerService.info("Knowledge graph User.id and Entity(ownerId, name) uniqueness constraints created (or already exist).");
    } finally {
      await session.close();
    }
  }

  async storeFact(
    userId: string,
    predicate: string,
    object: string,
    objectLabel: string
  ) {
    const session = this.getDriver().session();
    const timestamp = new Date().toISOString();

    try {
      const cleanLabel = objectLabel.trim();

      // Must start with a capital letter & only contain letters/digits/underscores
      if (!/^[A-Z][A-Za-z0-9_]*$/.test(cleanLabel)) {
        throw new Error(`Invalid objectLabel: "${objectLabel}"`);
      }

      const relType = predicate.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
      if (!relType) {
        throw new Error(`Invalid predicate: "${predicate}"`);
      }

      const cypher = `
      MERGE (u:User {id: $userId})
      MERGE (o:Entity:${cleanLabel} {name: $object, ownerId: $userId})
      MERGE (u)-[r:${relType}]->(o)
      SET  r.timestamp = datetime($timestamp),
           r.source    = 'llm_tool'
    `;

      await session.run(cypher, { userId, object, timestamp });
      return "Fact stored successfully";
    } catch (error) {
      this.loggerService.error("Error storing fact in Neo4j:", error);
      throw error;
    } finally {
      await session.close();
    }
  }

  async queryFacts(userId: string) {
    const session = this.getDriver().session({ defaultAccessMode: neo4j.session.READ });
    try {
      const result = await session.run(
        `
      MATCH (u:User {id: $userId})-[r]->(o:Entity {ownerId: $userId})
      WITH type(r)                    AS predicate,
           o.name                     AS object,
           head([l IN labels(o) WHERE l <> 'Entity']) AS objectLabel
      RETURN predicate, object, objectLabel
      ORDER BY predicate, object
      `,
        { userId }
      );

      return result.records.map(r => ({
        predicate: r.get("predicate"),
        object: r.get("object"),
        objectLabel: r.get("objectLabel") ?? null
      }));
    } finally {
      await session.close();
    }
  }

  async getUniqueRelationshipTypes(userId: string): Promise<string[]> {
    const session = this.getDriver().session({ defaultAccessMode: neo4j.session.READ });
    try {
      const result = await session.run(
        `
      MATCH (u:User {id: $userId})-[r]->(:Entity {ownerId: $userId})
      RETURN DISTINCT type(r) AS relationshipType
      ORDER BY relationshipType
      `,
        { userId }
      );
      return result.records.map(r => r.get("relationshipType"));
    } finally {
      await session.close();
    }
  }
}
